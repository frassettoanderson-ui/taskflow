<?php

declare(strict_types=1);

namespace App\Fiscal\Danfe;

use NFePHP\DA\NFe\Danfce;

/**
 * DANFCE (NFC-e) com o nome fantasia na primeira linha do cabeçalho e a razão social na seguinte.
 * Ligado por emitente (danfe_fantasia no cadastro do motor); os demais usam o Danfce padrão.
 */
final class DanfceComFantasia extends Danfce
{
    /** cabeçalho 4 mm mais alto que o padrão (18): a linha a mais do nome fantasia */
    protected $bloco1H = 22.0;

    protected function blocoI()
    {
        $originais = NomeFantasia::aplicar($this->emit, $this->enderEmit, false);
        try {
            return parent::blocoI();
        } finally {
            NomeFantasia::restaurar($originais);
        }
    }
}
